#include <iostream>
int main() {
    int i = 1;
    while (i--) std::cout << i;
    if (false && i++) i--;
    if (++i == 0) i++;
    for(int j=0;j<1;j++)i++;
    std::cout << i << '\n';
}
